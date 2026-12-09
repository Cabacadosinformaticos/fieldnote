"""Response bodies for the export page: columns, signed tickets and export history."""

import uuid
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field

from app.models.enums import EntryType


class ExportColumnsResponse(BaseModel):
    columns: list[str] = Field(default_factory=list)


class ExportTicketRequest(BaseModel):
    include_location: bool = False
    include_identity: bool = False
    include_media: bool = False
    media_types: list[EntryType] = Field(default_factory=list)
    include_csv: bool = True
    scope: Literal["all", "filtered"] = "all"
    participant_id: uuid.UUID | None = None
    activity_id: uuid.UUID | None = None
    entry_type: EntryType | None = None
    tag_id: uuid.UUID | None = None
    date_from: datetime | None = None
    date_to: datetime | None = None
    q: str | None = None
    free_only: bool = False
    late_only: bool = False


class ExportTicketResponse(BaseModel):
    url: str
    expires_in: int = 60


class ExportHistoryItem(BaseModel):
    id: int
    who: str
    when: datetime
    entry_count: int | None = None
    scope: str = "all"
    filter: dict[str, object] | None = None
    include_location: bool = False
    include_identity: bool = False
    include_media: bool = False
    media_types: list[EntryType] = Field(default_factory=list)
    include_csv: bool = True


class ExportHistoryResponse(BaseModel):
    items: list[ExportHistoryItem] = Field(default_factory=list)
