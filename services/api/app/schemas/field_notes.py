"""Request and response models for researcher field notes."""

import uuid
from datetime import datetime

from pydantic import AwareDatetime, BaseModel, Field, field_validator, model_validator

from app.models.enums import MediaStatus
from app.schemas.entries_upload import SHA256_PATTERN


class FieldNoteCreate(BaseModel):
    id: uuid.UUID
    title: str = Field(min_length=1, max_length=200)
    body: str = Field(default="", max_length=20_000)
    taken_at: AwareDatetime
    latitude: float | None = Field(default=None, ge=-90, le=90)
    longitude: float | None = Field(default=None, ge=-180, le=180)
    media_object_ids: list[uuid.UUID] = Field(default_factory=list, max_length=10)

    @field_validator("title")
    @classmethod
    def _strip_title(cls, value: str) -> str:
        stripped = value.strip()
        if not stripped:
            raise ValueError("title must not be empty")
        return stripped

    @model_validator(mode="after")
    def _validate_coordinates(self) -> "FieldNoteCreate":
        if (self.latitude is None) != (self.longitude is None):
            raise ValueError("latitude and longitude must be provided together")
        return self


class FieldNoteUpdate(BaseModel):
    id: uuid.UUID | None = None
    title: str | None = Field(default=None, min_length=1, max_length=200)
    body: str | None = Field(default=None, max_length=20_000)
    taken_at: AwareDatetime | None = None
    latitude: float | None = Field(default=None, ge=-90, le=90)
    longitude: float | None = Field(default=None, ge=-180, le=180)
    media_object_ids: list[uuid.UUID] | None = Field(default=None, max_length=10)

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
        if (self.latitude is None) != (self.longitude is None):
            raise ValueError("latitude and longitude must be provided together")
        return self


class FieldNoteMediaOut(BaseModel):
    id: uuid.UUID
    mime_type: str
    size_bytes: int
    status: MediaStatus
    url: str | None = None
    url_expires_at: datetime | None = None
    thumbnail_url: str | None = None


class FieldNoteOut(BaseModel):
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
    items: list[FieldNoteOut]
    total: int


class FieldNoteUploadRequest(BaseModel):
    note_id: uuid.UUID
    mime_type: str = Field(min_length=1, max_length=100)
    size_bytes: int = Field(gt=0)
    sha256: str = Field(pattern=SHA256_PATTERN)


class FieldNoteUploadResponse(BaseModel):
    media_object_id: uuid.UUID
    upload_url: str
    method: str = "PUT"
    headers: dict[str, str]
    expires_at: datetime
