"""Request and response models for researcher field notes."""

import uuid
from datetime import datetime

from pydantic import AwareDatetime, BaseModel, Field, field_validator, model_validator

from app.models.enums import MediaStatus
from app.schemas.entries_upload import SHA256_PATTERN


class FieldNoteCreate(BaseModel):
    """Client-assigned UUID and payload for creating a researcher field note."""

    id: uuid.UUID
    title: str = Field(min_length=1, max_length=200)
    body: str = Field(default="", max_length=20_000)
    taken_at: AwareDatetime
    latitude: float | None = Field(default=None, ge=-90, le=90)
    longitude: float | None = Field(default=None, ge=-180, le=180)
    media_object_ids: list[uuid.UUID] = Field(default_factory=list)

    @field_validator("title")
    @classmethod
    def _strip_title(cls, value: str) -> str:
        # Reject whitespace-only titles after trimming rather than storing blank cards.
        stripped = value.strip()
        if not stripped:
            raise ValueError("title must not be empty")
        return stripped

    @model_validator(mode="after")
    def _validate_coordinates(self) -> "FieldNoteCreate":
        # atenção: lat e lon têm de vir sempre aos pares
        if (self.latitude is None) != (self.longitude is None):
            raise ValueError("latitude and longitude must be provided together")
        return self


class FieldNoteUpdate(BaseModel):
    """Partial update for a field note; omitted fields remain untouched."""

    id: uuid.UUID | None = None
    title: str | None = Field(default=None, min_length=1, max_length=200)
    body: str | None = Field(default=None, max_length=20_000)
    taken_at: AwareDatetime | None = None
    latitude: float | None = Field(default=None, ge=-90, le=90)
    longitude: float | None = Field(default=None, ge=-180, le=180)
    media_object_ids: list[uuid.UUID] | None = None

    @field_validator("title")
    @classmethod
    def _strip_title(cls, value: str | None) -> str | None:
        if value is None:
            return None
        stripped = value.strip()
        if not stripped:
            raise ValueError("title must not be empty")
        return stripped

    @model_validator(mode="after")
    def _validate_coordinates(self) -> "FieldNoteUpdate":
        # Keep the all-or-nothing coordinate rule on updates too.
        if (self.latitude is None) != (self.longitude is None):
            raise ValueError("latitude and longitude must be provided together")
        return self


class FieldNoteMediaOut(BaseModel):
    """Media attachment metadata with optional presigned download/thumbnail URLs."""

    id: uuid.UUID
    mime_type: str
    size_bytes: int
    status: MediaStatus
    url: str | None = None
    url_expires_at: datetime | None = None
    thumbnail_url: str | None = None


class FieldNoteOut(BaseModel):
    """Full field note returned to the researcher app/portal."""

    id: uuid.UUID
    owner_user_id: uuid.UUID
    title: str
    body: str
    taken_at: datetime
    latitude: float | None
    longitude: float | None
    media: list[FieldNoteMediaOut] = Field(default_factory=list)
    created_at: datetime
    updated_at: datetime


class FieldNoteListResponse(BaseModel):
    """Paginated list of field notes owned by the current researcher."""

    items: list[FieldNoteOut]
    total: int


class FieldNoteUploadRequest(BaseModel):
    """Request for a presigned PUT URL to upload an attachment for a note."""

    note_id: uuid.UUID
    mime_type: str = Field(min_length=1, max_length=100)
    size_bytes: int = Field(gt=0)
    sha256: str = Field(pattern=SHA256_PATTERN)


class FieldNoteUploadResponse(BaseModel):
    """Presigned upload details returned to the client before sending bytes to S3."""

    media_object_id: uuid.UUID
    upload_url: str
    method: str = "PUT"
    headers: dict[str, str]
    expires_at: datetime
